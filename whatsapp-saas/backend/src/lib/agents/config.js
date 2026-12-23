/**
 * Configuração de um agente v2: padrão, template "Atacado de moda", normalização, validação e diff.
 *
 * A config é um JSON versionado por agente/empresa. Tudo que o motor usa vem daqui (nada de env).
 */

const { MODELS, modelInfo, TRANSCRIBE_MODELS, VOICE_MODELS } = require("./pricing")

const SCHEMA_VERSION = 1
/**
 * Regras do motor com que uma config foi PUBLICADA. Versões já publicadas (1) continuam se comportando
 * exatamente como antes; toda publicação nova grava 2. O que muda na 2:
 *  - gatilho com "Agente para de responder" desligado realmente continua atendendo e manda a mensagem de passagem;
 *  - "Fora do horário do time" sai mesmo se a mensagem de passagem não tiver {{quando}};
 *  - convivencia.maxSemRespostaReativo vale (antes era 6 fixo);
 *  - "Aceitar datas combinadas" desligado tira a ferramenta de agendar retorno;
 *  - o modelo de tarefas internas, que nada usa, deixa de exigir chave.
 */
const REGRAS_VERSAO = 2
const rules = require("../handoffRules")
const offers = require("../offers")
const usaRegrasNovas = (cfg) => Number(cfg?.regrasVersao || 1) >= 2
const DIAS = ["seg", "ter", "qua", "qui", "sex", "sab", "dom"]
const VOZ_QUANDO = ["lead_audio", "sempre"]
const QUEM_ATUA = ["agente", "humano", "encerrado"]
const UNIDADES = ["min", "h", "d"]

const TOOL_NAMES = [
  "add_tag",
  "remove_tag",
  "move_stage",
  "escalar_humano",
  "alertar_responsavel",
  "agendar_follow_up",
  "anotar_contato",
  "enviar_atalho",
  "enviar_link_catalogo",
  "transcrever_audio",
  "ler_imagem",
  "consultar_produto",
]

const ALERT_TYPES = [
  { key: "*", label: "Todos" },
  { key: "humano", label: "Passagem para humano (qualquer gatilho)" },
  { key: "orcamento", label: "Pronto para orçamento" },
  { key: "personalizado", label: "Personalizado" },
  { key: "reclamacao", label: "Reclamação / troca / pedido pago" },
  { key: "confianca", label: "Golpe / confiança" },
  { key: "midia_humana", label: "Pediu áudio, vídeo ou chamada" },
  { key: "sla", label: "Re-alerta de SLA" },
  { key: "erro", label: "Erros do agente" },
  { key: "gasto", label: "Limite de gasto" },
  { key: "relatorio", label: "Relatório diário" },
]

function clone(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v))
}

function isPlainObject(v) {
  return v != null && typeof v === "object" && !Array.isArray(v)
}

/** Mescla profunda: objetos mesclam, arrays e escalares do override substituem. */
function deepMerge(base, over) {
  if (!isPlainObject(base)) return over === undefined ? clone(base) : clone(over)
  const out = clone(base)
  if (!isPlainObject(over)) return out
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue
    if (isPlainObject(v) && isPlainObject(out[k])) out[k] = deepMerge(out[k], v)
    else out[k] = clone(v)
  }
  return out
}

function horarioPadrao() {
  const h = {}
  for (const d of DIAS) h[d] = { ativo: !["dom"].includes(d), inicio: d === "sab" ? "08:00" : "08:00", fim: d === "sab" ? "12:00" : "18:00" }
  return h
}

/** Configuração mínima (agente em branco). */
function blankConfig() {
  return {
    schemaVersion: SCHEMA_VERSION,
    regrasVersao: REGRAS_VERSAO,
    escopo: {
      contas: [],
      piloto: { ativo: true, telefones: [] },
      cutoverAfter: null,
      telefonesBloqueados: [],
    },
    cerebro: {
      modelo: "claude-sonnet-5-5",
      modeloReserva: "claude-haiku-5-5",
      esforco: "low",
      esforcoFu: "low",
      tokens: 1200,
      tokensFu: 500,
      contexto: 30,
      timeoutSeg: 60,
      modeloInterno: "claude-haiku-5-5",
      modeloImagem: "gpt-4o-mini",
    },
    identidade: {
      nome: "Assistente",
      empresa: "",
      apresentacao: "",
      tom: "",
      instrucoes: "",
      maxBaloes: 3,
      intervaloMinSeg: 2,
      intervaloMaxSeg: 5,
      debounceMinSeg: 12,
      debounceMaxSeg: 20,
      emoji: "pouco",
    },
    funil: {
      estagioInicial: "novo",
      estagios: [
        {
          key: "novo",
          nome: "Novo",
          etapaId: null,
          etapaNome: "Novo",
          objetivo: "Entender o que o lead procura.",
          instrucoes: "",
          criterioSaida: "",
          proximo: null,
          aoSair: { addTags: [], removeTags: [], etapaId: null },
          quemAtua: "agente",
          mensagemEntrada: "",
          followUp: { ativo: false, toques: [], ultimo: { estagio: null, addTags: [], etapaId: null } },
        },
      ],
      qualificado: { ativo: false, tag: "QUALIFICADO", criterio: "" },
      tagPrimeiraResposta: null,
    },
    conhecimento: {
      produtos: [],
      catalogo: { slug: "", ativo: false, ultimaSync: null, totalProdutos: 0, link: "" },
      regras: { pedidoMinimo: "", faixas: "", pagamento: "", frete: "", prazos: "", outras: "" },
      ofertas: [],
      ofertasRoteiro: [],
      links: [],
      faq: [],
      objecoes: [],
      texto: "",
      documentos: [],
    },
    mensagens: {
      abertura: { ativo: false, variantes: [], conversao: "respondeu" },
      passagem: { padrao: "", porGatilho: {} },
      reserva: [],
      foraHorario: "",
      frasesAnuncio: [],
    },
    followUp: {
      janela: { inicio: 8, fim: 22 },
      distribuirMin: 40,
      maxSemResposta: 3,
      diasSemMensagem: 30,
      responderForaJanela: true,
      marcos: { ativo: true, maxDias: 60 },
    },
    humano: { gatilhos: [] },
    alertas: {
      destinatarios: [],
      template: "",
      instanciaUserId: null,
      sla: { ativo: false, minutos: 30, maxRealertas: 2 },
    },
    ferramentas: Object.fromEntries(TOOL_NAMES.map((n) => [n, { ativo: false, permitidas: [] }])),
    convivencia: {
      tagsDesligam: ["ATENDIMENTO HUMANO"],
      tagsBloqueiamFu: [],
      etapasBloqueiamFu: [],
      pausaHumanaHoras: 24,
      fluxosSuprimidos: [],
      maxSemRespostaReativo: 6,
    },
    midia: {
      audio: { ativo: false, modelo: "gpt-4o-mini-transcribe", limiteConversaDia: 10 },
      imagem: { ativo: false, modelo: "gpt-4o-mini", limiteConversaDia: 10 },
      voz: vozPadrao(),
    },
    seguranca: { proibicoes: [], naoInventar: [], antiInjecao: true },
    equipe: { responsavel: "nosso time", horarios: horarioPadrao(), timezone: "America/Sao_Paulo" },
    ficha: { ativo: false, campos: [], validarTrecho: true },
    relatorio: { ativo: false, hora: 19 },
    posVenda: { ativo: false, estagio: null, toques: [] },
  }
}

const ATENDIMENTO_HUMANO = "ATENDIMENTO HUMANO"

/** Resposta em áudio (MiniMax). Envio em voiceReply.js, por enquanto só para telefones do piloto. */
function vozPadrao() {
  return { ativo: false, quando: "lead_audio", vozId: null, vozNome: "", modelo: "speech-2.8-turbo", velocidade: 1, limiteConversaDia: 5, maxCaracteres: 400 }
}

/** Template "Atacado de moda" (ponto de partida; o agente nasce como cópia). */
function templateAtacadoModa() {
  const base = blankConfig()
  const fu = (toques, ultimo) => ({
    ativo: true,
    toques: toques.map(([apos, unidade, angulo]) => ({ apos, unidade, angulo, ativo: true })),
    ultimo: { estagio: ultimo, addTags: [], etapaId: null },
  })
  const st = (key, nome, quemAtua, extra = {}) => ({
    key,
    nome,
    etapaId: null,
    etapaNome: nome,
    objetivo: "",
    instrucoes: "",
    criterioSaida: "",
    proximo: null,
    aoSair: { addTags: [], removeTags: [], etapaId: null },
    quemAtua,
    mensagemEntrada: "",
    followUp: { ativo: false, toques: [], ultimo: { estagio: null, addTags: [], etapaId: null } },
    ...extra,
  })
  return deepMerge(base, {
    identidade: {
      nome: "Ana",
      apresentacao: "Sou a {{agente}}, do atendimento da {{empresa}}.",
      tom: [
        "- Português do Brasil, informal e simpático, frases curtas.",
        "- Fala como vendedora de atacado: direta, prestativa, sem enrolar.",
        "- Uma pergunta por vez. Nunca repita pergunta já respondida.",
        "- Nunca use o nome da loja como nome da pessoa.",
      ].join("\n"),
      instrucoes:
        "Atenda lojistas e revendedores que querem comprar no atacado. Só cite produtos, preços e condições que estão na base de conhecimento. Se não souber, diga que vai confirmar com o time.",
    },
    funil: {
      estagioInicial: "novo",
      estagios: [
        st("novo", "Novo", "agente", {
          objetivo: "Cumprimentar e descobrir o que o lead procura.",
          instrucoes: "Pergunte de forma simples o que ele procura (produto, para revenda ou uso próprio).",
          criterioSaida: "O lead respondeu dizendo o que procura.",
          proximo: "qualificacao",
          followUp: fu([[20, "min", "retomar com uma pergunta fácil sobre o que ele procura"], [4, "h", "mostrar um produto em destaque"], [1, "d", "perguntar se ainda tem interesse"]], "nao_agora"),
        }),
        st("qualificacao", "Qualificação", "agente", {
          objetivo: "Entender tipo de cliente, cidade/UF, produto de interesse e quantidade aproximada.",
          instrucoes: "Descubra se é lojista/revendedor ou pessoa física, de qual cidade/UF, qual produto e quantas peças, uma pergunta por vez.",
          criterioSaida: "Sabemos o tipo de cliente, o produto de interesse e a quantidade aproximada.",
          proximo: "negociacao",
          followUp: fu([[30, "min", "retomar a última pergunta de forma leve"], [1, "d", "trazer um dado útil do produto de interesse"], [3, "d", "perguntar se ainda faz sentido"]], "nao_agora"),
        }),
        st("negociacao", "Negociação", "agente", {
          objetivo: "Apresentar produtos, preços por faixa, mínimo e pagamento; tirar dúvidas e objeções.",
          instrucoes: "Use só os preços da base. Ajude o lead a montar produto, cores, grade e quantidade.",
          criterioSaida: "O lead definiu produto, grade e quantidade e quer fechar ou pediu orçamento.",
          proximo: "orcamento",
          followUp: fu([[1, "h", "retomar a dúvida em aberto"], [1, "d", "lembrar a condição por faixa de quantidade"], [3, "d", "oferta vigente, se houver"], [7, "d", "perguntar se ainda tem interesse"]], "nao_agora"),
        }),
        st("orcamento", "Orçamento", "humano", { objetivo: "Humano monta o orçamento (frete, prazo, total).", aoSair: { addTags: [], removeTags: [], etapaId: null } }),
        st("venda", "Venda realizada", "humano", { objetivo: "Pedido fechado pelo humano." }),
        st("descarte", "Descarte", "encerrado", { objetivo: "Fora do perfil ou sem interesse." }),
        st("nao_agora", "Não agora", "agente", {
          objetivo: "Lead esfriou; retomar com calma.",
          instrucoes: "Retome com algo novo (lançamento, oferta, reposição). Sem pressão.",
          criterioSaida: "O lead voltou a conversar com interesse.",
          proximo: "qualificacao",
          followUp: fu([[15, "d", "novidade ou reposição de estoque"], [30, "d", "última tentativa, educada"]], "descarte"),
        }),
        st("personalizado", "Personalizado", "humano", {
          objetivo: "Pedido personalizado (estampa, bordado, etiqueta própria) — humano atende.",
          aoSair: { addTags: [], removeTags: [], etapaId: null },
        }),
      ],
      qualificado: {
        ativo: true,
        tag: "QUALIFICADO",
        criterio: "Lojista ou revendedor (CNPJ ou loja ativa) que quer comprar no atacado e já disse produto de interesse e quantidade a partir do pedido mínimo.",
      },
      tagPrimeiraResposta: null,
    },
    mensagens: {
      abertura: {
        ativo: true,
        conversao: "respondeu",
        variantes: [
          { key: "A", ativo: true, baloes: ["Oi! Aqui é a {{agente}}, da {{empresa}} 😊", "Me conta: você procura peças pra revenda ou pra uso próprio?"] },
          { key: "B", ativo: true, baloes: ["Oi, tudo bem? Sou a {{agente}}, do atacado da {{empresa}} 😊", "Qual produto você tá procurando?"] },
        ],
      },
      passagem: {
        padrao: "Perfeito! Vou chamar {{responsavel}} pra te ajudar com isso. {{quando}}",
        porGatilho: {
          orcamento: "Ótimo! Vou passar pro {{responsavel}} montar teu orçamento com frete e prazo. {{quando}}",
          personalizado: "Personalizado é com o {{responsavel}} 😊 Já passei teu contato. {{quando}}",
        },
      },
      reserva: ["Oi! Só um instante que já te respondo 😊"],
      foraHorario: "Nosso time volta {{quando}} e já te chama!",
      frasesAnuncio: [],
    },
    humano: {
      gatilhos: [
        {
          key: "midia_humana",
          ativo: true,
          nome: "Pediu áudio, vídeo do produto, chamada ou ação humana",
          descricao: "O lead pede para mandar áudio, vídeo do produto, chamada de vídeo/ligação, ou qualquer coisa que só uma pessoa pode fazer.",
          palavras: ["áudio", "audio", "vídeo", "video", "chamada", "ligação", "ligar", "falar com alguém", "atendente"],
          acao: { tags: [ATENDIMENTO_HUMANO], etapaId: null, estagio: null, mensagem: "", alertaTipo: "midia_humana", parar: true },
        },
        {
          key: "confianca",
          ativo: true,
          nome: "Golpe ou confiança da empresa",
          descricao: "O lead fala de golpe, tem medo de golpe ou quer saber se a empresa é confiável/existe/tem CNPJ/loja física.",
          palavras: ["golpe", "confiável", "confiavel", "seguro", "cnpj", "reclame aqui", "loja física"],
          acao: { tags: [ATENDIMENTO_HUMANO], etapaId: null, estagio: null, mensagem: "", alertaTipo: "confianca", parar: true },
        },
        {
          key: "personalizado",
          ativo: true,
          nome: "Interesse em personalizado",
          descricao: "O lead quer peça personalizada: estampa própria, bordado, logo, etiqueta própria, modelagem sob medida.",
          palavras: ["personalizado", "personalizada", "minha marca", "logo", "estampa", "bordado", "etiqueta"],
          acao: { tags: [ATENDIMENTO_HUMANO], etapaId: null, estagio: "personalizado", mensagem: "", alertaTipo: "personalizado", parar: true },
        },
        {
          key: "orcamento",
          ativo: true,
          nome: "Pronto para orçamento",
          descricao: "O lead já escolheu produto, cores/grade e quantidade e quer fechar, saber o total, o frete ou o prazo.",
          palavras: ["orçamento", "orcamento", "fechar", "quanto fica", "frete", "total"],
          acao: { tags: [ATENDIMENTO_HUMANO], etapaId: null, estagio: "orcamento", mensagem: "", alertaTipo: "orcamento", parar: true },
        },
        {
          key: "reclamacao",
          ativo: true,
          nome: "Reclamação, troca, defeito ou pedido já pago",
          descricao: "Reclamação, pedido de troca, peça com defeito, ou assunto de pedido já pago/enviado.",
          palavras: ["reclamação", "troca", "defeito", "não chegou", "paguei", "rastreio"],
          acao: { tags: [ATENDIMENTO_HUMANO], etapaId: null, estagio: null, mensagem: "", alertaTipo: "reclamacao", parar: true },
        },
        {
          key: "desconto",
          ativo: true,
          nome: "Pedido de desconto ou pedido muito grande",
          descricao: "O lead pede desconto fora das faixas da base, ou quer mais de 1000 peças.",
          palavras: ["desconto", "abaixa", "melhor preço"],
          acao: { tags: [ATENDIMENTO_HUMANO], etapaId: null, estagio: null, mensagem: "", alertaTipo: "humano", parar: true },
        },
      ],
    },
    alertas: {
      template: [
        "{{urgencia}} *{{motivo}}*",
        "👤 {{nome}} · {{telefone}}",
        "📍 Estágio: {{estagio}}",
        "🛒 Pedido: {{pedido}}",
        "📦 CEP: {{cep}}",
        "📝 {{resumo}}",
        "💬 Último trecho: \"{{ultimo_trecho}}\"",
        "🔗 {{link}}",
      ].join("\n"),
      sla: { ativo: true, minutos: 30, maxRealertas: 2 },
    },
    ferramentas: {
      add_tag: { ativo: true, permitidas: ["QUALIFICADO", ATENDIMENTO_HUMANO] },
      remove_tag: { ativo: false, permitidas: [] },
      move_stage: { ativo: true, permitidas: [] },
      escalar_humano: { ativo: true, permitidas: [] },
      alertar_responsavel: { ativo: true, permitidas: [] },
      agendar_follow_up: { ativo: true, permitidas: [] },
      anotar_contato: { ativo: true, permitidas: [] },
      enviar_atalho: { ativo: false, permitidas: [] },
      enviar_link_catalogo: { ativo: true, permitidas: [] },
      transcrever_audio: { ativo: true, permitidas: [] },
      ler_imagem: { ativo: true, permitidas: [] },
      consultar_produto: { ativo: true, permitidas: [] },
    },
    convivencia: {
      tagsDesligam: [ATENDIMENTO_HUMANO],
      tagsBloqueiamFu: [ATENDIMENTO_HUMANO],
      etapasBloqueiamFu: [],
      pausaHumanaHoras: 24,
      fluxosSuprimidos: [],
      maxSemRespostaReativo: 6,
    },
    midia: {
      audio: { ativo: true, modelo: "gpt-4o-mini-transcribe", limiteConversaDia: 10 },
      imagem: { ativo: true, modelo: "gpt-4o-mini", limiteConversaDia: 10 },
      voz: vozPadrao(),
    },
    seguranca: {
      proibicoes: [
        "Nunca dar desconto fora das faixas da base.",
        "Nunca prometer prazo de entrega.",
        "Nunca calcular frete — passar para o humano.",
        "Nunca falar de concorrentes.",
      ],
      naoInventar: ["preços", "prazos", "estoque", "formas de pagamento", "dados da empresa"],
      antiInjecao: true,
    },
    ficha: {
      ativo: true,
      campos: [
        { key: "tipo_cliente", label: "Tipo de cliente (lojista, revendedor, pessoa física)", campoKey: null },
        { key: "cidade_uf", label: "Cidade/UF", campoKey: null },
        { key: "cnpj", label: "CNPJ", campoKey: null },
        { key: "produto_interesse", label: "Produto de interesse", campoKey: null },
        { key: "grade", label: "Cores e grade (tamanhos)", campoKey: null },
        { key: "quantidade", label: "Quantidade", campoKey: null },
        { key: "cep", label: "CEP", campoKey: null },
        { key: "pagamento", label: "Forma de pagamento preferida", campoKey: null },
      ],
    },
    followUp: { janela: { inicio: 8, fim: 22 }, distribuirMin: 40, maxSemResposta: 3, diasSemMensagem: 45 },
    posVenda: {
      ativo: false,
      estagio: "venda",
      toques: [
        { apos: 2, unidade: "d", angulo: "confirmar que o pedido foi separado/enviado", ativo: true },
        { apos: 10, unidade: "d", angulo: "perguntar se chegou tudo certo e se gostou", ativo: true },
        { apos: 30, unidade: "d", angulo: "convidar para repor o estoque (recompra)", ativo: true },
      ],
    },
  })
}

const BUILTIN_TEMPLATES = {
  atacado_moda: {
    key: "atacado_moda",
    name: "Atacado de moda",
    niche: "moda atacado",
    description: "Funil Novo → Qualificação → Negociação → Orçamento (humano) → Venda (humano), com gatilhos de humano e follow-up por estágio.",
    config: templateAtacadoModa,
  },
  em_branco: {
    key: "em_branco",
    name: "Em branco",
    niche: null,
    description: "Só o mínimo; você monta tudo.",
    config: blankConfig,
  },
}

/** Gatilho (regra de passagem) com todos os campos; os da Fase 3 nascem neutros. */
function gatilhoBase() {
  return {
    key: "",
    ativo: true,
    nome: "",
    descricao: "",
    palavras: [],
    ...rules.extrasRegra(),
    acao: { tags: [], etapaId: null, estagio: null, mensagem: "", alertaTipo: "humano", parar: true, ...rules.extrasAcao() },
  }
}

/** Completa a config com os campos padrão (tolerante a versões antigas/incompletas). */
function normalizeConfig(cfg) {
  const base = blankConfig()
  const merged = deepMerge(base, isPlainObject(cfg) ? cfg : {})
  merged.schemaVersion = SCHEMA_VERSION
  merged.regrasVersao = isPlainObject(cfg) ? Number(cfg.regrasVersao || 1) : REGRAS_VERSAO
  // O campo não valia (era 6 fixo) e todo agente guardava 5 sem ninguém escolher: mantém os 6 de verdade.
  if (!usaRegrasNovas(merged) && merged.convivencia.maxSemRespostaReativo === 5) merged.convivencia.maxSemRespostaReativo = 6
  // ferramentas: garante todas as chaves
  for (const n of TOOL_NAMES) {
    if (!isPlainObject(merged.ferramentas[n])) merged.ferramentas[n] = { ativo: false, permitidas: [] }
    if (!Array.isArray(merged.ferramentas[n].permitidas)) merged.ferramentas[n].permitidas = []
    merged.ferramentas[n].ativo = Boolean(merged.ferramentas[n].ativo)
  }
  // estágios: completa cada um
  const stBase = blankConfig().funil.estagios[0]
  merged.funil.estagios = (Array.isArray(merged.funil.estagios) ? merged.funil.estagios : []).map((s) => deepMerge(stBase, s))
  merged.humano.gatilhos = (merged.humano.gatilhos || []).map((g) =>
    deepMerge(gatilhoBase(), g),
  )
  merged.conhecimento.ofertasRoteiro = (Array.isArray(merged.conhecimento.ofertasRoteiro) ? merged.conhecimento.ofertasRoteiro : []).map(offers.completar)
  for (const d of DIAS) merged.equipe.horarios[d] = deepMerge({ ativo: false, inicio: "08:00", fim: "18:00" }, merged.equipe.horarios[d])
  return merged
}

/** Rascunho como ele vai ficar ao publicar (sempre com as regras novas do motor). */
function normalizeDraft(cfg) {
  const out = normalizeConfig(cfg)
  out.regrasVersao = REGRAS_VERSAO
  return out
}

/**
 * Por que o agente para mesmo com "Agente para de responder" desligado, ou null.
 * A tag que desliga o agente e o estágio de humano vencem o interruptor.
 */
function motivoParaMesmoAssim(cfg, g) {
  const desliga = (cfg.convivencia?.tagsDesligam || []).map((t) => String(t).toLowerCase())
  const tag = (g?.acao?.tags || []).find((t) => desliga.includes(String(t).toLowerCase()))
  if (tag) return `a tag ${tag} desliga o agente (Convivência)`
  const st = g?.acao?.estagio ? cfg.funil.estagios.find((s) => s.key === g.acao.estagio) : null
  if (st && st.quemAtua !== "agente") return `o estágio "${st.nome}" não é atendido pelo agente`
  return null
}

/** Gatilhos que valem agora: o do aceite de uma oferta acompanha o estado dela (ver offers.js). */
function gatilhosAtivos(cfg) {
  return offers.regrasComOfertas(cfg.humano.gatilhos.filter((g) => g.ativo), cfg.conhecimento?.ofertasRoteiro)
}

/** O gatilho faz o agente parar? (nas regras antigas, sempre parava) */
function gatilhoPara(cfg, g) {
  if (!usaRegrasNovas(cfg)) return true
  return g?.acao?.parar !== false || Boolean(motivoParaMesmoAssim(cfg, g))
}

/** O agente pode marcar retorno na data pedida pelo lead? (nas regras antigas o interruptor não era lido) */
function aceitaMarcos(cfg) {
  return !usaRegrasNovas(cfg) || cfg.followUp?.marcos?.ativo !== false
}

/** Mensagem de passagem efetiva de um gatilho, antes de preencher as variáveis. */
function textoPassagem(cfg, g) {
  return String(g?.acao?.mensagem || "").trim() || cfg.mensagens.passagem.porGatilho?.[g?.key] || cfg.mensagens.passagem.padrao || ""
}

/** O que muda no comportamento ao passar esta config das regras antigas para as novas (lista de textos). */
function impactoRegrasNovas(cfg) {
  const out = []
  for (const g of (cfg?.humano?.gatilhos || []).filter((x) => x.ativo)) {
    const txt = textoPassagem(cfg, g)
    if (g.acao?.parar === false && !motivoParaMesmoAssim(cfg, g)) out.push(`Gatilho "${g.nome || g.key}": o agente passa a continuar atendendo.`)
    if (String(cfg.mensagens.foraHorario || "").trim() && txt && !txt.includes("{{quando}}")) {
      out.push(`Gatilho "${g.nome || g.key}": fora do horário, a mensagem passa a incluir o texto "Fora do horário do time".`)
    }
  }
  if (cfg?.followUp?.marcos?.ativo === false && cfg.ferramentas?.agendar_follow_up?.ativo) out.push("O agente deixa de aceitar datas combinadas com o lead (interruptor desligado).")
  const { providerOf } = require("./pricing")
  const c = cfg?.cerebro || {}
  if (c.modeloInterno && ![c.modelo, c.modeloReserva].filter(Boolean).map(providerOf).includes(providerOf(c.modeloInterno))) {
    out.push("A chave do modelo de tarefas internas deixa de ser exigida (nada usa esse modelo).")
  }
  return out
}

function digits(v) {
  return String(v || "").replace(/\D/g, "")
}

function hhmmOk(v) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ""))
}

/**
 * Valida a config.
 * ctx: { memberUserIds:[], sdrUserId, instancePhones:[{userId, phone}], stageIdsByUser:{userId:[ids]}, quickReplyIds:[] }
 * Devolve { errors: [{path,msg}], warnings: [{path,msg}] }.
 */
function validateConfig(cfgIn, ctx = {}) {
  const cfg = normalizeConfig(cfgIn)
  const errors = []
  const warnings = []
  const err = (path, msg) => errors.push({ path, msg })
  const warn = (path, msg) => warnings.push({ path, msg })

  // 1. Escopo
  const members = new Set(ctx.memberUserIds || [])
  if (!cfg.escopo.contas.length) warn("escopo.contas", "Nenhuma conta escolhida: o agente não atende ninguém.")
  for (const uid of cfg.escopo.contas) {
    if (ctx.memberUserIds && !members.has(uid)) err("escopo.contas", "Conta fora desta empresa.")
    if (ctx.sdrUserId && uid === ctx.sdrUserId) err("escopo.contas", "Esta conta é atendida pelo SDR Vesto v2; escolha outra.")
  }
  if (cfg.escopo.piloto.ativo && !cfg.escopo.piloto.telefones.filter((p) => digits(p).length >= 10).length) {
    warn("escopo.piloto", "Modo piloto ligado sem telefones: o agente não responde ninguém.")
  }
  if (cfg.escopo.cutoverAfter && Number.isNaN(new Date(cfg.escopo.cutoverAfter).getTime())) err("escopo.cutoverAfter", "Data inválida.")

  // 2. Cérebro
  const ids = new Set(MODELS.map((m) => m.id))
  if (!ids.has(cfg.cerebro.modelo)) err("cerebro.modelo", "Modelo desconhecido.")
  if (cfg.cerebro.modeloReserva && !ids.has(cfg.cerebro.modeloReserva)) err("cerebro.modeloReserva", "Modelo reserva desconhecido.")
  if (cfg.cerebro.modeloReserva && cfg.cerebro.modeloReserva === cfg.cerebro.modelo) err("cerebro.modeloReserva", "A reserva tem que ser diferente do principal.")
  if (cfg.cerebro.modeloInterno && !ids.has(cfg.cerebro.modeloInterno)) err("cerebro.modeloInterno", "Modelo de tarefas internas desconhecido.")
  const mi = modelInfo(cfg.cerebro.modelo)
  for (const k of ["esforco", "esforcoFu"]) {
    if (mi?.efforts?.length && cfg.cerebro[k] && !mi.efforts.includes(cfg.cerebro[k])) err(`cerebro.${k}`, "Esforço não suportado por este modelo.")
  }
  if (!(cfg.cerebro.tokens >= 200 && cfg.cerebro.tokens <= 8000)) err("cerebro.tokens", "Entre 200 e 8000.")
  if (!(cfg.cerebro.tokensFu >= 100 && cfg.cerebro.tokensFu <= 4000)) err("cerebro.tokensFu", "Entre 100 e 4000.")
  if (!(cfg.cerebro.contexto >= 6 && cfg.cerebro.contexto <= 120)) err("cerebro.contexto", "Entre 6 e 120 mensagens.")
  if (!(cfg.cerebro.timeoutSeg >= 10 && cfg.cerebro.timeoutSeg <= 180)) err("cerebro.timeoutSeg", "Entre 10 e 180 segundos.")

  // 3. Identidade
  const id = cfg.identidade
  if (!String(id.nome || "").trim()) err("identidade.nome", "Dê um nome ao agente.")
  if (!(id.maxBaloes >= 1 && id.maxBaloes <= 6)) err("identidade.maxBaloes", "Entre 1 e 6.")
  if (!(id.intervaloMinSeg >= 0 && id.intervaloMaxSeg >= id.intervaloMinSeg && id.intervaloMaxSeg <= 30)) err("identidade.intervalo", "Intervalo entre balões inválido (0–30 s, mín ≤ máx).")
  if (!(id.debounceMinSeg >= 3 && id.debounceMaxSeg >= id.debounceMinSeg && id.debounceMaxSeg <= 120)) err("identidade.debounce", "Debounce inválido (3–120 s, mín ≤ máx).")
  if (!["nunca", "pouco", "livre"].includes(id.emoji)) err("identidade.emoji", "Use nunca, pouco ou livre.")

  // 4. Funil
  const keys = new Set()
  for (const [i, s] of cfg.funil.estagios.entries()) {
    const p = `funil.estagios.${i}`
    if (!/^[a-z0-9_]{1,40}$/.test(String(s.key || ""))) err(`${p}.key`, "Chave do estágio: minúsculas, números e _ (até 40).")
    if (keys.has(s.key)) err(`${p}.key`, `Estágio repetido: ${s.key}.`)
    keys.add(s.key)
    if (!String(s.nome || "").trim()) err(`${p}.nome`, "Estágio sem nome.")
    if (!QUEM_ATUA.includes(s.quemAtua)) err(`${p}.quemAtua`, "Quem atua: agente, humano ou encerrado.")
    if (!s.etapaId) warn(`${p}.etapaId`, `Estágio "${s.nome}" sem etapa do Kanban mapeada.`)
    for (const [j, t] of (s.followUp?.toques || []).entries()) {
      if (!(Number(t.apos) > 0)) err(`${p}.followUp.toques.${j}.apos`, "Tempo do toque tem que ser maior que zero.")
      if (!UNIDADES.includes(t.unidade)) err(`${p}.followUp.toques.${j}.unidade`, "Unidade: min, h ou d.")
    }
  }
  if (!cfg.funil.estagios.length) err("funil.estagios", "Cadastre pelo menos um estágio.")
  if (cfg.funil.estagioInicial && !keys.has(cfg.funil.estagioInicial)) err("funil.estagioInicial", "Estágio inicial não existe.")
  for (const [i, s] of cfg.funil.estagios.entries()) {
    if (s.proximo && !keys.has(s.proximo)) err(`funil.estagios.${i}.proximo`, `Próximo estágio "${s.proximo}" não existe.`)
    const ult = s.followUp?.ultimo?.estagio
    if (ult && !keys.has(ult)) err(`funil.estagios.${i}.followUp.ultimo`, `Estágio "${ult}" não existe.`)
  }
  if (cfg.funil.qualificado.ativo && !String(cfg.funil.qualificado.criterio || "").trim()) {
    err("funil.qualificado.criterio", "Descreva quando o lead vira QUALIFICADO (dispara evento na Meta).")
  }

  // 5. Base
  for (const [i, o] of cfg.conhecimento.ofertas.entries()) {
    if (o.validaAte && Number.isNaN(new Date(o.validaAte).getTime())) err(`conhecimento.ofertas.${i}.validaAte`, "Data de validade inválida.")
  }
  if (cfg.conhecimento.catalogo.ativo && !/^[a-z0-9-]{2,60}$/.test(String(cfg.conhecimento.catalogo.slug || ""))) {
    err("conhecimento.catalogo.slug", "Slug do catálogo inválido.")
  }

  // 6. Mensagens
  const ab = cfg.mensagens.abertura
  if (ab.ativo) {
    const ativas = (ab.variantes || []).filter((v) => v.ativo !== false && (v.baloes || []).some((b) => String(b || "").trim()))
    if (!ativas.length) err("mensagens.abertura", "Abertura ligada sem nenhuma variante com texto.")
    if (!/^(respondeu|estagio:[a-z0-9_]+|tag:.+)$/.test(String(ab.conversao || ""))) err("mensagens.abertura.conversao", "Conversão: respondeu, estagio:<chave> ou tag:<nome>.")
  }

  // 7. Follow-up
  const fu = cfg.followUp
  if (!(fu.janela.inicio >= 0 && fu.janela.inicio <= 23 && fu.janela.fim >= 1 && fu.janela.fim <= 24 && fu.janela.inicio !== fu.janela.fim)) {
    err("followUp.janela", "Janela inválida (horas de 0 a 24, início ≠ fim).")
  }
  if (!(fu.distribuirMin >= 0 && fu.distribuirMin <= 240)) err("followUp.distribuirMin", "Distribuição entre 0 e 240 minutos.")
  if (!(fu.maxSemResposta >= 1 && fu.maxSemResposta <= 20)) err("followUp.maxSemResposta", "Entre 1 e 20.")

  // 8. Gatilhos
  const gkeys = new Set()
  for (const [i, g] of cfg.humano.gatilhos.entries()) {
    if (!/^[a-z0-9_]{1,40}$/.test(String(g.key || ""))) err(`humano.gatilhos.${i}.key`, "Chave do gatilho inválida.")
    if (gkeys.has(g.key)) err(`humano.gatilhos.${i}.key`, "Gatilho repetido.")
    gkeys.add(g.key)
    if (!String(g.descricao || "").trim()) err(`humano.gatilhos.${i}.descricao`, "Descreva o gatilho para o modelo.")
    if (g.ativo && g.acao?.parar === false) {
      const porque = motivoParaMesmoAssim(cfg, g)
      if (porque) warn(`humano.gatilhos.${i}.acao.parar`, `Gatilho "${g.nome || g.key}": você pediu para o agente continuar, mas ele vai parar porque ${porque}.`)
    }
    if (String(g.acao?.mensagem || "").trim() && String(cfg.mensagens.passagem.porGatilho?.[g.key] || "").trim()) {
      warn(`mensagens.passagem.porGatilho.${g.key}`, `A mensagem por motivo de "${g.nome || g.key}" não é usada: o gatilho tem mensagem própria.`)
    }
    for (const e of rules.validarExtras(g, { variaveis: ["loja"] })) err(`humano.gatilhos.${i}.${e.path}`, `Regra "${g.nome || g.key}": ${e.msg}`)
    if (g.ativo && g.acao?.alertaTipo == null && (rules.temLembretes(g) || rules.temColeta(g))) {
      warn(`humano.gatilhos.${i}.acao.alertaTipo`, `Regra "${g.nome || g.key}": sem tipo de alerta escolhido, vai para quem recebe "Passagem para humano".`)
    }
    if (g.ativo && rules.temLembretes(g) && cfg.alertas.sla?.ativo && gatilhoPara(cfg, g)) {
      warn(`humano.gatilhos.${i}.acao.lembretes.ativo`, `Regra "${g.nome || g.key}": usa os próprios lembretes; o SLA geral não vale para ela.`)
    }
    if (g.acao?.estagio && !keys.has(g.acao.estagio)) err(`humano.gatilhos.${i}.acao.estagio`, `Estágio "${g.acao.estagio}" não existe.`)
  }

  // 8a. Combinações que deixam o lead no vácuo
  if (!cfg.alertas.sla?.ativo) {
    for (const [i, g] of cfg.humano.gatilhos.entries()) {
      if (!g.ativo || rules.temLembretes(g)) continue
      if (gatilhoPara(cfg, g)) {
        warn(`humano.gatilhos.${i}.acao.lembretes.ativo`, `Regra "${g.nome || g.key}": para o agente, bloqueia o follow-up e não tem lembrete. Se ninguém responder, o lead fica no vácuo. Ligue os lembretes da regra ou o re-alerta de SLA.`)
      } else if (rules.prometeRetorno(g)) {
        warn(`humano.gatilhos.${i}.acao.mensagem`, `Regra "${g.nome || g.key}": a mensagem promete retorno de uma pessoa, mas o agente continua atendendo e ninguém é lembrado.`)
      }
    }
  }

  // 8b. Ofertas com roteiro
  const ofs = cfg.conhecimento.ofertasRoteiro
  for (const e of offers.validarLista(ofs, { regras: cfg.humano.gatilhos })) err(`conhecimento.ofertasRoteiro${e.path ? `.${e.path}` : ""}`, e.msg)
  for (const a of offers.avisos(ofs, cfg.humano.gatilhos.filter((g) => g.ativo))) warn(`conhecimento.ofertasRoteiro.${a.path}`, a.msg)
  if (offers.ativas(ofs, { teste: true }).length && !cfg.ferramentas.escalar_humano.ativo) {
    err("ferramentas.escalar_humano", "Há oferta com roteiro no ar e a ferramenta de passar para humano está desligada: ninguém seria avisado do aceite.")
  }
  for (const [i, g] of cfg.humano.gatilhos.entries()) {
    const minhas = ofs.filter((o) => g.key && o?.regra === g.key)
    if (g.ativo && minhas.length && !offers.ativas(minhas).length) {
      warn(`humano.gatilhos.${i}.ativo`, `Regra "${g.nome || g.key}": só vale para os leads quando a oferta "${minhas[0].nome || minhas[0].key}" estiver ligada.`)
    }
  }

  // 9. Alertas
  const instPhones = new Map((ctx.instancePhones || []).map((x) => [digits(x.phone), x]))
  for (const [i, d] of cfg.alertas.destinatarios.entries()) {
    const ph = digits(d.telefone)
    if (ph.length < 10) err(`alertas.destinatarios.${i}.telefone`, "Telefone com DDI+DDD (ex.: 5511999998888).")
    const hit = [...instPhones.keys()].find((p) => p && (p === ph || p.endsWith(ph.slice(-10)) || ph.endsWith(p.slice(-10))))
    if (hit) warn(`alertas.destinatarios.${i}.telefone`, "Este número está conectado no CRM como instância: o alerta pode disparar saudação, fluxo ou evento Meta na outra conta.")
  }
  if (!cfg.alertas.destinatarios.length && cfg.humano.gatilhos.some((g) => g.ativo)) {
    warn("alertas.destinatarios", "Gatilhos de humano ligados sem destinatário de alerta.")
  }
  if (cfg.alertas.instanciaUserId && ctx.memberUserIds && !members.has(cfg.alertas.instanciaUserId)) {
    err("alertas.instanciaUserId", "Instância de envio fora desta empresa.")
  }

  // 10. Ferramentas
  if (cfg.ferramentas.enviar_atalho.ativo && !cfg.ferramentas.enviar_atalho.permitidas.length) {
    warn("ferramentas.enviar_atalho", "enviar_atalho ligado sem atalhos permitidos.")
  }
  if (cfg.ferramentas.enviar_link_catalogo.ativo && !cfg.conhecimento.catalogo.link && !cfg.conhecimento.links.length) {
    warn("ferramentas.enviar_link_catalogo", "Sem link de catálogo cadastrado.")
  }

  // 11. Convivência
  if (!(cfg.convivencia.pausaHumanaHoras >= 0 && cfg.convivencia.pausaHumanaHoras <= 720)) err("convivencia.pausaHumanaHoras", "Entre 0 e 720 horas.")

  if (!(cfg.convivencia.maxSemRespostaReativo >= 2 && cfg.convivencia.maxSemRespostaReativo <= 20)) err("convivencia.maxSemRespostaReativo", "Entre 2 e 20.")

  // 12. Mídia
  if (cfg.midia.audio.ativo && !TRANSCRIBE_MODELS.some((m) => m.id === cfg.midia.audio.modelo)) err("midia.audio.modelo", "Modelo de transcrição desconhecido.")

  const vz = cfg.midia.voz
  if (vz.ativo) {
    warn("midia.voz.ativo", cfg.escopo.piloto.ativo ? "Responder em áudio: em teste, só para os números do piloto." : "Responder em áudio: em teste, só sai para números do piloto. Com o piloto desligado, o agente responde só em texto.")
    if (typeof vz.vozId !== "string" || !vz.vozId.trim() || vz.vozId.length > 256) err("midia.voz.vozId", "Responder em áudio: escolha a voz do agente.")
    if (!VOZ_QUANDO.includes(vz.quando)) err("midia.voz.quando", "Responder em áudio: escolha quando usar.")
    if (!VOICE_MODELS.some((m) => m.id === vz.modelo)) err("midia.voz.modelo", "Responder em áudio: qualidade desconhecida.")
    if (!(vz.velocidade >= 0.5 && vz.velocidade <= 2)) err("midia.voz.velocidade", "Responder em áudio: velocidade entre 0,5 e 2.")
    if (!(Number.isInteger(vz.limiteConversaDia) && vz.limiteConversaDia >= 1 && vz.limiteConversaDia <= 50)) err("midia.voz.limiteConversaDia", "Responder em áudio: limite de 1 a 50 áudios por conversa por dia.")
    if (!(Number.isInteger(vz.maxCaracteres) && vz.maxCaracteres >= 50 && vz.maxCaracteres <= 1000)) err("midia.voz.maxCaracteres", "Responder em áudio: tamanho entre 50 e 1000 caracteres.")
  }

  // 16. Equipe
  for (const d of DIAS) {
    const h = cfg.equipe.horarios[d]
    if (h.ativo && (!hhmmOk(h.inicio) || !hhmmOk(h.fim) || h.inicio >= h.fim)) err(`equipe.horarios.${d}`, "Horário inválido (HH:MM, início antes do fim).")
  }
  if (cfg.posVenda.ativo && cfg.posVenda.estagio && !keys.has(cfg.posVenda.estagio)) err("posVenda.estagio", "Estágio de pós-venda não existe.")

  return { errors, warnings, config: cfg }
}

/** Achata a config em { "a.b.0.c": valor } para diff. */
function flatten(obj, prefix = "", out = {}) {
  if (Array.isArray(obj)) {
    if (!obj.length) out[prefix] = []
    obj.forEach((v, i) => flatten(v, prefix ? `${prefix}.${i}` : String(i), out))
  } else if (isPlainObject(obj)) {
    const keys = Object.keys(obj)
    if (!keys.length && prefix) out[prefix] = {}
    for (const k of keys) flatten(obj[k], prefix ? `${prefix}.${k}` : k, out)
  } else {
    out[prefix] = obj
  }
  return out
}

/** Diferenças entre duas configs: [{ path, antes, depois }]. */
function diffConfigs(a, b) {
  const fa = flatten(a ? normalizeConfig(a) : {})
  const fb = flatten(b ? normalizeConfig(b) : {})
  const keys = new Set([...Object.keys(fa), ...Object.keys(fb)])
  const out = []
  for (const k of [...keys].sort()) {
    // Controle interno: só aparece como mudança quando muda mesmo o comportamento deste agente.
    if (k === "regrasVersao" && !(b && impactoRegrasNovas(normalizeConfig(b)).length)) continue
    const va = fa[k]
    const vb = fb[k]
    if (JSON.stringify(va) !== JSON.stringify(vb)) out.push({ path: k, antes: va === undefined ? null : va, depois: vb === undefined ? null : vb })
  }
  return out
}

/** Copia uma config para outra empresa: remove tudo que é da origem (contas, telefones, ids de etapa/tag/atalho/fluxo). */
function stripForCopy(cfgIn) {
  const cfg = normalizeConfig(cfgIn)
  cfg.escopo = { contas: [], piloto: { ativo: true, telefones: [] }, cutoverAfter: null, telefonesBloqueados: [] }
  if (cfg.funil.quadroId !== undefined) cfg.funil.quadroId = null
  for (const s of cfg.funil.estagios) {
    s.etapaId = null
    s.aoSair.etapaId = null
    if (s.followUp?.ultimo) s.followUp.ultimo.etapaId = null
  }
  for (const g of cfg.humano.gatilhos) g.acao.etapaId = null
  cfg.alertas.destinatarios = []
  cfg.alertas.instanciaUserId = null
  cfg.ferramentas.enviar_atalho.permitidas = []
  cfg.ferramentas.move_stage.permitidas = []
  cfg.convivencia.fluxosSuprimidos = []
  cfg.convivencia.etapasBloqueiamFu = []
  cfg.conhecimento.documentos = []
  // A voz é da conta MiniMax da empresa de origem.
  Object.assign(cfg.midia.voz, { ativo: false, vozId: null, vozNome: "" })
  for (const c of cfg.ficha.campos) c.campoKey = null
  return cfg
}

module.exports = {
  SCHEMA_VERSION,
  DIAS,
  QUEM_ATUA,
  TOOL_NAMES,
  ALERT_TYPES,
  BUILTIN_TEMPLATES,
  ATENDIMENTO_HUMANO,
  blankConfig,
  templateAtacadoModa,
  normalizeConfig,
  normalizeDraft,
  gatilhoBase,
  usaRegrasNovas,
  gatilhoPara,
  textoPassagem,
  aceitaMarcos,
  impactoRegrasNovas,
  validateConfig,
  diffConfigs,
  stripForCopy,
  gatilhosAtivos,
  deepMerge,
  flatten,
  digits,
}

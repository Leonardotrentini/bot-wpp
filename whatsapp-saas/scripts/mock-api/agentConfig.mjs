// Modelo de configuração do agente v2, copiado (só dados e funções puras) de backend/src/lib/agents.
// Usado apenas pelo servidor de mentira; não importa nada do backend.
const SCHEMA_VERSION = 1
const REGRAS_VERSAO = 2
const extrasRegra = () => ({ naoDispara: [], condicao: { tipo: "nenhuma", valores: [] }, dados: [] })
const extrasAcao = () => ({
  mensagemForaHorario: "",
  aviso: "",
  coletar: { ativo: false, chave: "", nome: "", opcoes: [], aviso: "", mensagemJaInformado: "" },
  lembretes: { ativo: false, minutos: [15, 60], inicio: 8, fim: 23 },
})
const DIAS = ["seg", "ter", "qua", "qui", "sex", "sab", "dom"]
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

// ── preços ──
const MODELS = [
  { id: "claude-opus-5-5", provider: "anthropic", label: "Claude Opus 5.5", in: 4, out: 20, cacheWrite: 5, cacheRead: 0.2, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
  { id: "claude-sonnet-5-5", provider: "anthropic", label: "Claude Sonnet 5.5", in: 2, out: 10, cacheWrite: 2.5, cacheRead: 0.1, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
  { id: "claude-haiku-5-5", provider: "anthropic", label: "Claude Haiku 5.5", in: 0.1, out: 0.5, cacheWrite: 0.125, cacheRead: 0.01, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
  { id: "claude-fable-5-2", provider: "anthropic", label: "Claude Fable 5.2", in: 8, out: 40, cacheWrite: 10, cacheRead: 0.2, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
  { id: "gpt-4o-mini", provider: "openai", label: "GPT-4o mini", in: 0.15, out: 0.6, cacheWrite: 0.15, cacheRead: 0.075, efforts: [], defaultEffort: null },
  { id: "gpt-4o", provider: "openai", label: "GPT-4o", in: 2.5, out: 10, cacheWrite: 2.5, cacheRead: 1.25, efforts: [], defaultEffort: null },
  { id: "gpt-4.1-mini", provider: "openai", label: "GPT-4.1 mini", in: 0.4, out: 1.6, cacheWrite: 0.4, cacheRead: 0.1, efforts: [], defaultEffort: null },
  { id: "gpt-4.1", provider: "openai", label: "GPT-4.1", in: 2, out: 8, cacheWrite: 2, cacheRead: 0.5, efforts: [], defaultEffort: null },
]

/** Transcrição (US$ por minuto de áudio). */
const TRANSCRIBE_MODELS = [
  { id: "gpt-4o-mini-transcribe", label: "GPT-4o mini transcribe", perMinute: 0.003 },
  { id: "gpt-4o-transcribe", label: "GPT-4o transcribe", perMinute: 0.006 },
  { id: "whisper-1", label: "Whisper", perMinute: 0.006 },
]

/** Voz (texto → áudio) da MiniMax: US$ por 1M de caracteres, preço avulso (pacote mensal costuma sair mais barato). */
const VOICE_MODELS = [
  { id: "speech-2.8-turbo", label: "Turbo (mais barata)", perMillionChars: 60 },
  { id: "speech-2.8-hd", label: "HD (mais qualidade)", perMillionChars: 100 },
]

const publicModelList = () => ({
  models: MODELS.map((m) => ({ id: m.id, provider: m.provider, label: m.label, priceIn: m.in, priceOut: m.out, efforts: m.efforts, defaultEffort: m.defaultEffort })),
  transcribe: TRANSCRIBE_MODELS,
  voiceModels: VOICE_MODELS,
})

/** Diferenças entre duas configs: [{ path, antes, depois }]. */
function diffConfigs(a, b, path = "", out = []) {
  if (JSON.stringify(a) === JSON.stringify(b)) return out
  if (isPlainObject(a) && isPlainObject(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diffConfigs(a[k], b[k], path ? `${path}.${k}` : k, out)
    return out
  }
  out.push({ path, antes: a ?? null, depois: b ?? null })
  return out
}

/** Completa gatilhos com os campos novos, como normalizeConfig do backend. */
function normalize(cfg) {
  const c = deepMerge(blankConfig(), cfg || {})
  c.humano.gatilhos = c.humano.gatilhos.map((g) =>
    deepMerge({ ...extrasRegra(), acao: { tags: [], etapaId: null, estagio: null, mensagem: "", alertaTipo: "humano", parar: true, ...extrasAcao() } }, g),
  )
  return c
}

export { TOOL_NAMES, ALERT_TYPES, BUILTIN_TEMPLATES, blankConfig, templateAtacadoModa, normalize, deepMerge, clone, diffConfigs, publicModelList }
